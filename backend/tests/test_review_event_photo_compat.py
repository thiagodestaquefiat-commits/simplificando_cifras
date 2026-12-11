import base64,io
from PIL import Image
from sqlalchemy import event as sql_event
from app.database import db
from app.models import Event, EventPhoto
from test_event_permissions import register,auth,event_payload


def image():
    out=io.BytesIO();Image.new('RGB',(512,512),'blue').save(out,'JPEG',quality=82)
    return 'data:image/jpeg;base64,'+base64.b64encode(out.getvalue()).decode()


def setup(client):
    token=register(client,'leader-user','Leader');register(client,'member-user','Member')
    response=client.post('/api/collaboration/events',headers=auth(token),json=event_payload())
    assert response.status_code==201
    return token,response.json


def test_old_client_edit_preserves_photo_and_event_delete_cascades(client,app):
    token,created=setup(client);url='/api/collaboration/events/'+created['id'];photo=image()
    uploaded=client.put(url+'/photo',headers=auth(token),json={'photoUrl':photo,'remoteVersion':created['remoteVersion']})
    assert uploaded.status_code==200
    old_payload=event_payload();old_payload['remoteVersion']=uploaded.json['remoteVersion'];old_payload['title']='Old client edit'
    edited=client.put(url,headers=auth(token),json=old_payload)
    assert edited.status_code==200,edited.json
    assert edited.json['photoUrl']==photo
    assert client.delete(url,headers=auth(token)).status_code==204
    with app.app_context():assert db.session.get(EventPhoto,created['id']) is None


def test_new_table_creation_does_not_change_existing_events(client,app):
    token,created=setup(client)
    with app.app_context():
        EventPhoto.__table__.drop(db.engine);db.create_all()
        assert db.session.get(Event,created['id']).title==created['title']
    read=client.get('/api/collaboration/events/'+created['id'],headers=auth(token))
    assert read.status_code==200 and read.json['photoUrl'] is None


def test_photo_list_query_cost(client,app):
    token,created=setup(client)
    for i in range(1,5):
        payload=event_payload();payload['id']='extra-event-'+str(i);payload['repertoire']=[]
        assert client.post('/api/collaboration/events',headers=auth(token),json=payload).status_code==201
    statements=[]
    def record(connection,cursor,statement,params,context,many):
        if 'event_photos' in statement.lower():statements.append(statement)
    with app.app_context():
        sql_event.listen(db.engine,'before_cursor_execute',record)
        response=client.get('/api/collaboration/events',headers=auth(token))
        sql_event.remove(db.engine,'before_cursor_execute',record)
    assert response.status_code==200
    print('\nPHOTO_QUERY_COUNT_FOR_5_EVENTS='+str(len(statements)))
    assert len(statements)==1
